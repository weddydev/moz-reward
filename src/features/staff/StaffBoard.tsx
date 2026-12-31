"use client";

import { MailPlus, RotateCw, ShieldCheck, UserMinus, UserCog, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { Modal } from "@/components/ui/Modal";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Switch } from "@/components/ui/Switch";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { usePasskeyStepUp } from "@/features/auth/passkey-step-up";
import { proveWithPasskey } from "@/features/auth/prove-with-passkey";
import { PlanLockNotice } from "@/features/dashboard/PlanLock";
import { formatDate } from "@/lib/format-date";
import {
  changeStaffRoleAction,
  deactivateStaffAction,
  inviteStaffAction,
  resendInviteAction,
  revokeInviteAction,
  stepUpForTeamAction,
  transferOwnershipAction,
  updateStaffMemberAction,
} from "./actions";
import type { TeamStepUpPurpose } from "./input";

export type StaffMemberView = {
  staffId: string;
  name: string;
  email: string;
  role: "owner" | "staff";
  active: boolean;
  perAwardLimit: number | null;
  canRevealPhone: boolean;
  /** P3-04: may create, edit and end offers (owner's choice, off by default). */
  canManageOffers: boolean;
  isYou: boolean;
};

export type StaffInviteView = {
  id: string;
  /** `reenrol`: a team member's link to set up two-step again after Moz Rewards reset it; it can only be cancelled. */
  kind: "join" | "reenrol";
  email: string;
  role: "owner" | "staff";
  /** The invite lets them see customers' phone numbers: sending it again needs the owner's code (P5-14). */
  canRevealPhone?: boolean;
  expiresAt: string;
  expired: boolean;
};

type Result<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      error: { code?: string; message: string; fieldErrors?: Record<string, string[]> };
    };

const DEFAULT_LIMIT = 200;
const ROLE_LABEL = { owner: "Owner", staff: "Staff" } as const;
/** P2-11: today's email limit is reached; the invite email goes out by itself after midnight (UK). */
const QUEUED_MESSAGE =
  "Invite saved. We've hit today's email limit, so the email goes out first thing tomorrow.";

const REVEAL_HINT = "They'll be able to see customers' phone numbers, so confirm it's you.";

/** Six digits from an authenticator app, as typed (spaces and anything else dropped). */
const digits = (v: string): string => v.replace(/\D/g, "").slice(0, 6);

/**
 * The owner's confirmation inside a form (step-up): their code or a passkey, checked before the change is sent. Once
 * accepted it stands until a change uses it up, so correcting another field doesn't ask for a second code; it stands
 * for its own purpose only, as on the server.
 */
function useOwnerProof(shopId: string, purpose: TeamStepUpPurpose) {
  const [code, setCode] = useState("");
  const [provedFor, setProvedFor] = useState<TeamStepUpPurpose | null>(null);
  const proved = provedFor === purpose;
  return {
    code,
    setCode,
    ready: proved || code.length === 6,
    /** Asks again: the server had no confirmation left, the role changed, or the form starts over. */
    clear: (): void => {
      setCode("");
      setProvedFor(null);
    },
    /** The message to show at the code field, or null once confirmed. */
    prove: async (withPasskey: boolean): Promise<string | null> => {
      if (proved) return null;
      const step = withPasskey
        ? await proveWithPasskey((proof) => stepUpForTeamAction({ shopId, purpose, ...proof }))
        : await stepUpForTeamAction({ shopId, purpose, code });
      if (!step.ok) return step.error.fieldErrors?.["code"]?.[0] ?? step.error.message;
      setProvedFor(purpose);
      return null;
    },
  };
}

/**
 * The owner's Staff page (P2-04, PRODUCT §14 Staff). Invite by email (staff or owner), set each staff member's
 * award limit and phone permission, change roles, transfer ownership and deactivate. Granting or removing the owner
 * role, or letting staff see phone numbers (P5-14), asks for a code from the owner's authenticator app first (step-up,
 * SECURITY §2); a change to the owner's own role ends their sessions, so they are sent to sign in again.
 */
export function StaffBoard({
  shopId,
  team,
  invites,
  awardCapGold,
  country,
  planLocks = { edit: null, invite: null },
}: {
  shopId: string;
  team: StaffMemberView[];
  invites: StaffInviteView[];
  awardCapGold: number;
  /** The shop's country: an invite's last day is on its calendar (none: the UK). */
  country?: string;
  /**
   * P2-10: why the plan pauses invites and team changes, or null. Cancelling an invite, deactivating and
   * transferring ownership stay available: removing access never waits on a payment (plan §3).
   */
  planLocks?: { edit: string | null; invite: string | null };
}): React.JSX.Element {
  const router = useRouter();
  const [dialog, setDialog] = useState<
    | { kind: "invite" }
    | { kind: "edit"; member: StaffMemberView }
    | { kind: "role"; member: StaffMemberView }
    | { kind: "transfer"; member: StaffMemberView }
    | { kind: "deactivate"; member: StaffMemberView }
    | { kind: "resend"; invite: StaffInviteView }
    | null
  >(null);
  const close = (): void => {
    setDialog(null);
  };
  const done = (message: string): void => {
    setDialog(null);
    toast(message, "success");
    router.refresh();
  };
  const signedOut = (): void => {
    // The change ended this session (0006): sign in again with the password and the code.
    router.push("/staff/sign-in?returnTo=%2Fdashboard");
  };
  const active = team.filter((m) => m.active);
  const inactive = team.filter((m) => !m.active);

  async function inviteAction(
    kind: "resend" | "revoke",
    id: string,
    cancelled = "Invite cancelled.",
  ): Promise<void> {
    const res =
      kind === "resend"
        ? await resendInviteAction({ shopId, inviteId: id })
        : await revokeInviteAction({ shopId, inviteId: id });
    if (!res.ok) {
      toast(res.error.message, "error");
      return;
    }
    if ("emailSent" in res.data) resent(res.data);
    else done(cancelled);
  }

  function resent({ emailSent, emailQueued }: { emailSent: boolean; emailQueued: boolean }): void {
    if (emailSent) done("New invite link sent.");
    else if (emailQueued) done(QUEUED_MESSAGE);
    else {
      setDialog(null);
      toast("The invite is saved, but the email didn't send. Try Resend again shortly.", "error");
      router.refresh();
    }
  }

  return (
    <div className="flex flex-col gap-6" data-testid="staff-board">
      <PlanLockNotice reason={planLocks.invite ?? planLocks.edit} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-body text-ink-2">
          {active.length} {active.length === 1 ? "person" : "people"} on your team
        </p>
        <Button
          size={46}
          icon={<Icon icon={MailPlus} size={18} />}
          disabled={planLocks.invite !== null}
          onClick={() => {
            setDialog({ kind: "invite" });
          }}
          data-testid="staff-invite-open"
        >
          Invite
        </Button>
      </div>

      <section aria-labelledby="team-heading" className="flex flex-col gap-3">
        <h2 id="team-heading" className="text-h3">
          Team
        </h2>
        <ul className="flex flex-col gap-3" data-testid="staff-team">
          {active.map((m) => (
            <li key={m.staffId}>
              <MemberRow
                member={m}
                editLocked={planLocks.edit !== null}
                onEdit={() => {
                  setDialog({ kind: "edit", member: m });
                }}
                onRole={() => {
                  setDialog({ kind: "role", member: m });
                }}
                onTransfer={() => {
                  setDialog({ kind: "transfer", member: m });
                }}
                onDeactivate={() => {
                  setDialog({ kind: "deactivate", member: m });
                }}
              />
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="invites-heading" className="flex flex-col gap-3">
        <h2 id="invites-heading" className="text-h3">
          Invites waiting
        </h2>
        {invites.length === 0 ? (
          <EmptyState
            title="No invites waiting"
            message="Invite someone and they'll show here until they join."
          />
        ) : (
          <ul className="flex flex-col gap-3" data-testid="staff-invites">
            {invites.map((i) => (
              <li key={i.id}>
                <Card
                  className="flex flex-wrap items-center justify-between gap-3 p-4"
                  data-testid="staff-invite-row"
                >
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-body truncate font-semibold">{i.email}</span>
                    <span className="text-small text-ink-2">
                      {i.kind === "reenrol" ? "Two-step set-up link" : ROLE_LABEL[i.role]} ·{" "}
                      {i.expired
                        ? "Link expired"
                        : `Link works until ${formatDate(new Date(i.expiresAt), country)}`}
                    </span>
                  </div>
                  <div className="flex gap-2">
                    {i.kind === "join" ? (
                      <Button
                        variant="ghost"
                        size={46}
                        icon={<Icon icon={RotateCw} size={16} />}
                        disabled={planLocks.invite !== null}
                        onClick={() => {
                          if (i.role === "owner" || i.canRevealPhone)
                            setDialog({ kind: "resend", invite: i });
                          else return inviteAction("resend", i.id);
                        }}
                        data-testid="staff-invite-resend"
                      >
                        Resend
                      </Button>
                    ) : null}
                    <Button
                      variant="ghost"
                      size={46}
                      icon={<Icon icon={X} size={16} />}
                      onClick={() =>
                        inviteAction(
                          "revoke",
                          i.id,
                          i.kind === "reenrol" ? "Set-up link cancelled." : undefined,
                        )
                      }
                      data-testid="staff-invite-revoke"
                    >
                      Cancel
                    </Button>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      {inactive.length > 0 ? (
        <section aria-labelledby="former-heading" className="flex flex-col gap-3">
          <h2 id="former-heading" className="text-h3">
            Deactivated
          </h2>
          <ul className="flex flex-col gap-2" data-testid="staff-inactive">
            {inactive.map((m) => (
              <li key={m.staffId} className="text-body text-ink-2">
                {m.name} · {m.email}
              </li>
            ))}
          </ul>
          <p className="text-small text-ink-2">To bring someone back, send them a new invite.</p>
        </section>
      ) : null}

      <InviteDialog
        open={dialog?.kind === "invite"}
        shopId={shopId}
        cap={awardCapGold}
        onClose={close}
        onDone={({ emailSent, emailQueued }) => {
          if (emailSent) done("Invite sent.");
          else if (emailQueued) done(QUEUED_MESSAGE);
          else {
            setDialog(null);
            toast(
              "The invite is saved, but the email didn't send. Use Resend to try again.",
              "error",
            );
            router.refresh();
          }
        }}
      />
      {dialog?.kind === "edit" ? (
        <EditDialog
          shopId={shopId}
          cap={awardCapGold}
          member={dialog.member}
          onClose={close}
          onDone={done}
        />
      ) : null}
      {dialog?.kind === "role" ? (
        <CodeDialog
          shopId={shopId}
          title={dialog.member.role === "owner" ? "Make staff" : "Make owner"}
          description={
            dialog.member.role === "owner"
              ? `${dialog.member.name} will be a staff member with an award limit of ${String(DEFAULT_LIMIT)} gold.${dialog.member.isYou ? " You'll be signed out and lose access to Staff and Settings." : ""}`
              : `${dialog.member.name} will be able to do everything you can, including managing the team.`
          }
          confirmLabel="Change role"
          run={() =>
            changeStaffRoleAction({
              shopId,
              staffId: dialog.member.staffId,
              role: dialog.member.role === "owner" ? "staff" : "owner",
              perAwardLimit:
                dialog.member.role === "owner" ? Math.min(DEFAULT_LIMIT, awardCapGold) : null,
            })
          }
          onClose={close}
          onDone={() => {
            if (dialog.member.isYou) signedOut();
            else done("Role changed. They'll sign in again.");
          }}
        />
      ) : null}
      {dialog?.kind === "resend" ? (
        <CodeDialog
          shopId={shopId}
          title={dialog.invite.role === "owner" ? "Resend owner invite" : "Resend invite"}
          description={`${dialog.invite.email} gets a new link that lasts 7 days. Once they join, they can ${dialog.invite.role === "owner" ? "do everything you can" : "see customers' phone numbers"}.`}
          hint={dialog.invite.role === "owner" ? undefined : REVEAL_HINT}
          purpose={dialog.invite.role === "owner" ? "staff-role" : "staff-reveal"}
          confirmLabel="Resend invite"
          run={() => resendInviteAction({ shopId, inviteId: dialog.invite.id })}
          onClose={close}
          onDone={resent}
        />
      ) : null}
      {dialog?.kind === "transfer" ? (
        <CodeDialog
          shopId={shopId}
          title="Transfer ownership"
          description={`${dialog.member.name} becomes the owner. You stay on the team as staff, and you'll be signed out now.`}
          confirmLabel="Transfer ownership"
          destructive
          run={() => transferOwnershipAction({ shopId, staffId: dialog.member.staffId })}
          onClose={close}
          onDone={signedOut}
        />
      ) : null}
      {dialog?.kind === "deactivate" ? (
        dialog.member.role === "owner" ? (
          <CodeDialog
            shopId={shopId}
            title="Deactivate owner"
            description={`${dialog.member.name} is signed out at once and can no longer open the dashboard.`}
            confirmLabel="Deactivate"
            destructive
            run={() => deactivateStaffAction({ shopId, staffId: dialog.member.staffId })}
            onClose={close}
            onDone={() => {
              done("Deactivated.");
            }}
          />
        ) : (
          <ConfirmDialog
            title="Deactivate staff member"
            description={`${dialog.member.name} is signed out at once and can no longer open the dashboard. You can invite them again later.`}
            confirmLabel="Deactivate"
            run={() => deactivateStaffAction({ shopId, staffId: dialog.member.staffId })}
            onClose={close}
            onDone={() => {
              done("Deactivated.");
            }}
          />
        )
      ) : null}
    </div>
  );
}

function MemberRow({
  member: m,
  editLocked,
  onEdit,
  onRole,
  onTransfer,
  onDeactivate,
}: {
  member: StaffMemberView;
  /** P2-10: limits and roles are paused by the plan (transfer and deactivate stay). */
  editLocked: boolean;
  onEdit: () => void;
  onRole: () => void;
  onTransfer: () => void;
  onDeactivate: () => void;
}): React.JSX.Element {
  return (
    <Card
      className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
      data-testid="staff-member"
      data-email={m.email}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-body truncate font-semibold">
            {m.name}
            {m.isYou ? " (you)" : ""}
          </span>
          <Badge tone={m.role === "owner" ? "featured" : "neutral"}>{ROLE_LABEL[m.role]}</Badge>
        </div>
        <span className="text-small text-ink-2 truncate">{m.email}</span>
        {m.role === "staff" ? (
          <span className="text-small text-ink-2" data-testid="staff-member-limits">
            Up to {m.perAwardLimit === null ? "any amount" : `${String(m.perAwardLimit)} gold`} per
            award · {m.canRevealPhone ? "Can see phone numbers" : "Can't see phone numbers"} ·{" "}
            {m.canManageOffers ? "Can manage offers" : "Can't manage offers"}
          </span>
        ) : null}
      </div>
      {/* Ghost buttons only: the row steps back by their 20 px padding (`.m-btn.m-sm`), so the first label lines
          up with the card's text, on every wrapped line too (P2-A close design review). */}
      <div className="-ml-5 flex flex-wrap gap-2">
        {m.role === "staff" ? (
          <Button
            variant="ghost"
            size={46}
            icon={<Icon icon={UserCog} size={16} />}
            disabled={editLocked}
            onClick={onEdit}
            data-testid="staff-edit"
          >
            Edit
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size={46}
          icon={<Icon icon={ShieldCheck} size={16} />}
          disabled={editLocked}
          onClick={onRole}
          data-testid="staff-role"
        >
          {m.role === "owner" ? "Make staff" : "Make owner"}
        </Button>
        {m.role === "staff" ? (
          <Button variant="ghost" size={46} onClick={onTransfer} data-testid="staff-transfer">
            Transfer ownership
          </Button>
        ) : null}
        {!m.isYou ? (
          <Button
            variant="ghost"
            size={46}
            icon={<Icon icon={UserMinus} size={16} />}
            onClick={onDeactivate}
            data-testid="staff-deactivate"
          >
            Deactivate
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

function InviteDialog({
  open,
  shopId,
  cap,
  onClose,
  onDone,
}: {
  open: boolean;
  shopId: string;
  cap: number;
  onClose: () => void;
  onDone: (result: { emailSent: boolean; emailQueued: boolean }) => void;
}): React.JSX.Element {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"staff" | "owner">("staff");
  const [limit, setLimit] = useState(String(Math.min(DEFAULT_LIMIT, cap)));
  const [reveal, setReveal] = useState(false);
  const proof = useOwnerProof(shopId, role === "owner" ? "staff-role" : "staff-reveal");
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const passkey = usePasskeyStepUp();
  const emailField = useRef<HTMLInputElement>(null);
  const formId = useId();
  const needsProof = role === "owner" || reveal;

  const reset = (): void => {
    setEmail("");
    setRole("staff");
    setLimit(String(Math.min(DEFAULT_LIMIT, cap)));
    setReveal(false);
    proof.clear();
    setErrors({});
  };

  /** `withPasskey`: an invite that needs the owner's confirmation, given with a passkey instead of the code (P5-07). */
  async function submit(withPasskey = false): Promise<void> {
    (withPasskey ? setPasskeyBusy : setBusy)(true);
    try {
      const unproved = needsProof ? await proof.prove(withPasskey) : null;
      if (unproved !== null) {
        setErrors({ code: unproved });
        setTries((n) => n + 1);
        return;
      }
      const res = await inviteStaffAction({
        shopId,
        email,
        role,
        perAwardLimit: role === "staff" ? Number(limit) || 0 : null,
        canRevealPhone: role === "staff" && reveal,
      });
      if (!res.ok) {
        const f = res.error.fieldErrors ?? {};
        if (res.error.code === "MFA_REQUIRED") proof.clear();
        setErrors({
          email: f["email"]?.[0],
          perAwardLimit: f["perAwardLimit"]?.[0],
          form: f["email"] || f["perAwardLimit"] ? undefined : res.error.message,
        });
        setTries((n) => n + 1);
        return;
      }
      reset();
      onDone(res.data);
    } finally {
      (withPasskey ? setPasskeyBusy : setBusy)(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => {
        reset();
        onClose();
      }}
      title="Invite to your team"
      description="They'll get an email with a link that works once and lasts 7 days. They set a password and turn on two-step verification before they can open the dashboard."
      initialFocus={emailField}
      footer={
        <Button
          block
          loading={busy}
          type="submit"
          form={formId}
          disabled={email.trim() === "" || (needsProof && !proof.ready) || passkeyBusy}
          data-testid="staff-invite-send"
        >
          Send invite
        </Button>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4"
        data-testid="staff-invite-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <TextField
          ref={emailField}
          label="Email address"
          type="email"
          autoComplete="off"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setErrors({});
          }}
          error={errors["email"]}
          errorKey={tries}
          data-testid="staff-invite-email"
        />
        <SegmentedControl
          label="Role"
          options={[
            { value: "staff", label: "Staff" },
            { value: "owner", label: "Owner" },
          ]}
          value={role}
          onChange={(next) => {
            setRole(next);
            proof.clear();
            setErrors({});
          }}
        />
        {role === "staff" ? (
          <>
            <TextField
              label="Most gold per award without your approval"
              hint={`Between 1 and ${String(cap)} gold.`}
              inputMode="numeric"
              value={limit}
              onChange={(e) => {
                setLimit(e.target.value.replace(/\D/g, "").slice(0, 7));
                setErrors({});
              }}
              error={errors["perAwardLimit"]}
              errorKey={tries}
              data-testid="staff-invite-limit"
            />
            <Switch
              checked={reveal}
              onCheckedChange={setReveal}
              label="Can see customers' phone numbers"
              description="Every reveal is logged."
            />
          </>
        ) : null}
        {needsProof ? (
          <TextField
            label="Authenticator code"
            hint={
              role === "owner"
                ? "Making someone an owner gives them full control, so confirm it's you."
                : REVEAL_HINT
            }
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={proof.code}
            onChange={(e) => {
              proof.setCode(digits(e.target.value));
              setErrors({});
            }}
            error={errors["code"]}
            errorKey={tries}
            data-testid="staff-invite-code"
          />
        ) : null}
        {needsProof && passkey ? (
          <Button
            type="button"
            variant="ghost"
            size={46}
            loading={passkeyBusy}
            disabled={busy || email.trim() === ""}
            onClick={() => {
              if (!passkeyBusy) void submit(true);
            }}
            data-testid="staff-invite-passkey"
          >
            Send with a passkey
          </Button>
        ) : null}
        {errors["form"] ? (
          <p role="alert" className="text-small text-danger">
            {errors["form"]}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

function EditDialog({
  shopId,
  cap,
  member,
  onClose,
  onDone,
}: {
  shopId: string;
  cap: number;
  member: StaffMemberView;
  onClose: () => void;
  onDone: (message: string) => void;
}): React.JSX.Element {
  const [limit, setLimit] = useState(String(member.perAwardLimit ?? Math.min(DEFAULT_LIMIT, cap)));
  const [reveal, setReveal] = useState(member.canRevealPhone);
  const [offers, setOffers] = useState(member.canManageOffers);
  const proof = useOwnerProof(shopId, "staff-reveal");
  // The permission is new here, or the server says it is (another owner turned it off since this page loaded).
  const [asked, setAsked] = useState(!member.canRevealPhone);
  const needsProof = reveal && asked;
  const [error, setError] = useState<string | undefined>();
  const [codeError, setCodeError] = useState<string | undefined>();
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const passkey = usePasskeyStepUp();
  const formId = useId();

  async function save(withPasskey = false): Promise<void> {
    (withPasskey ? setPasskeyBusy : setBusy)(true);
    try {
      const unproved = needsProof ? await proof.prove(withPasskey) : null;
      if (unproved !== null) {
        setCodeError(unproved);
        setTries((n) => n + 1);
        return;
      }
      const res = await updateStaffMemberAction({
        shopId,
        staffId: member.staffId,
        perAwardLimit: Number(limit) || 0,
        canRevealPhone: reveal,
        canManageOffers: offers,
      });
      if (!res.ok) {
        if (res.error.code === "MFA_REQUIRED") {
          proof.clear();
          setAsked(true);
          setCodeError(res.error.message);
        } else setError(res.error.fieldErrors?.["perAwardLimit"]?.[0] ?? res.error.message);
        setTries((n) => n + 1);
        return;
      }
      onDone("Saved.");
    } finally {
      (withPasskey ? setPasskeyBusy : setBusy)(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Edit ${member.name}`}
      footer={
        <Button
          block
          loading={busy}
          type="submit"
          form={formId}
          disabled={(needsProof && !proof.ready) || passkeyBusy}
          data-testid="staff-edit-save"
        >
          Save
        </Button>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4"
        data-testid="staff-edit-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <TextField
          label="Most gold per award without your approval"
          hint={`Between 1 and ${String(cap)} gold.`}
          inputMode="numeric"
          value={limit}
          onChange={(e) => {
            setLimit(e.target.value.replace(/\D/g, "").slice(0, 7));
            setError(undefined);
          }}
          error={error}
          errorKey={tries}
          data-testid="staff-edit-limit"
        />
        <Switch
          checked={reveal}
          onCheckedChange={setReveal}
          label="Can see customers' phone numbers"
          description="Applies from their next reveal. Every reveal is logged."
        />
        {needsProof ? (
          <TextField
            label="Authenticator code"
            hint={REVEAL_HINT}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={proof.code}
            onChange={(e) => {
              proof.setCode(digits(e.target.value));
              setCodeError(undefined);
            }}
            error={codeError}
            errorKey={tries}
            data-testid="staff-edit-code"
          />
        ) : null}
        {needsProof && passkey ? (
          <Button
            type="button"
            variant="ghost"
            size={46}
            loading={passkeyBusy}
            disabled={busy}
            onClick={() => {
              if (!passkeyBusy) void save(true);
            }}
            data-testid="staff-edit-passkey"
          >
            Save with a passkey
          </Button>
        ) : null}
        <Switch
          checked={offers}
          onCheckedChange={setOffers}
          label="Can manage offers"
          description="Create, edit and end offers and Daily Drops. Every change is logged."
        />
      </form>
    </Modal>
  );
}

/** A team change that needs the owner's authenticator code (or a passkey, P5-07) first (step-up), then `run`. */
function CodeDialog<T>({
  shopId,
  title,
  description,
  confirmLabel,
  hint = "Confirm it's you before changing who owns the shop.",
  purpose = "staff-role",
  destructive = false,
  run,
  onClose,
  onDone,
}: {
  shopId: string;
  title: string;
  description: string;
  confirmLabel: string;
  hint?: string | undefined;
  purpose?: TeamStepUpPurpose;
  destructive?: boolean;
  run: () => Promise<Result<T>>;
  onClose: () => void;
  onDone: (data: T) => void;
}): React.JSX.Element {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const passkey = usePasskeyStepUp();
  const field = useRef<HTMLInputElement>(null);
  const formId = useId();

  async function confirm(withPasskey = false): Promise<void> {
    (withPasskey ? setPasskeyBusy : setBusy)(true);
    try {
      const step = withPasskey
        ? await proveWithPasskey((proof) => stepUpForTeamAction({ shopId, purpose, ...proof }))
        : await stepUpForTeamAction({ shopId, purpose, code });
      if (!step.ok) {
        setError(step.error.fieldErrors?.["code"]?.[0] ?? step.error.message);
        setTries((n) => n + 1);
        return;
      }
      const res = await run();
      if (!res.ok) {
        setError(res.error.message);
        setTries((n) => n + 1);
        return;
      }
      onDone(res.data);
    } finally {
      (withPasskey ? setPasskeyBusy : setBusy)(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      description={description}
      initialFocus={field}
      footer={
        <Button
          block
          variant={destructive ? "destructive" : "molten"}
          loading={busy}
          type="submit"
          form={formId}
          disabled={code.length !== 6 || passkeyBusy}
          data-testid="staff-code-confirm"
        >
          {confirmLabel}
        </Button>
      }
    >
      <form
        id={formId}
        data-testid="staff-code-dialog"
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (code.length === 6 && !busy && !passkeyBusy) void confirm();
        }}
      >
        <TextField
          ref={field}
          label="Authenticator code"
          hint={hint}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={(e) => {
            setCode(digits(e.target.value));
            setError(undefined);
          }}
          error={error}
          errorKey={tries}
          data-testid="staff-code"
        />
        {passkey ? (
          <Button
            type="button"
            variant="ghost"
            size={46}
            loading={passkeyBusy}
            disabled={busy}
            onClick={() => {
              if (!passkeyBusy) void confirm(true);
            }}
            data-testid="staff-code-passkey"
          >
            Use a passkey
          </Button>
        ) : null}
      </form>
    </Modal>
  );
}

function ConfirmDialog({
  title,
  description,
  confirmLabel,
  run,
  onClose,
  onDone,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  run: () => Promise<Result<unknown>>;
  onClose: () => void;
  onDone: () => void;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      description={description}
      footer={
        <Button
          block
          variant="destructive"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const res = await run();
              if (!res.ok) setError(res.error.message);
              else onDone();
            } finally {
              setBusy(false);
            }
          }}
          data-testid="staff-confirm"
        >
          {confirmLabel}
        </Button>
      }
    >
      {error ? (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}
