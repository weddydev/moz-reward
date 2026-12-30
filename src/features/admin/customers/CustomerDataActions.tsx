"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import { formatDate } from "@/lib/format-date";
import { eraseCustomerAction, openDataRequestAction, stepUpForEraseAction } from "./actions";
import { ConfirmDialog } from "./ConfirmDialog";
import { NO_NAME } from "./view";
import { type Problem, problemOf, ReasonDialog } from "../ReasonDialog";
import { StepUpDialog } from "../StepUpDialog";

type Dialog = "export" | "deletion" | "erase" | "step-up" | null;

/**
 * Data requests and erasure on the admin customer page (P2-13, PRODUCT §17; plan §1, §5, §6): admin owner and
 * support open an export (the customer gets the download link, never the admin) or a deletion request (due in one
 * month); only the admin owner erases, once a deletion request is open: type the member ID (the email address for an
 * account that never joined a shop), then the authenticator code bound to this account. The erasure runs as a job.
 */
export function CustomerDataActions({
  userId,
  name,
  confirmWith,
  exportOpen,
  deletionOpen,
  canErase,
}: {
  userId: string;
  name: string;
  /** What the admin types to confirm the erasure: the member ID, or the email address when there is none. */
  confirmWith: { kind: "member"; value: string } | { kind: "email"; value: string };
  exportOpen: boolean;
  deletionOpen: boolean;
  /** The admin owner (support can open requests but not erase). */
  canErase: boolean;
}): React.JSX.Element {
  const router = useRouter();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [typed, setTyped] = useState("");
  const who = name === NO_NAME ? "this account" : name;

  async function openRequest(kind: "export" | "deletion"): Promise<string | null> {
    const res = await openDataRequestAction({ userId, kind });
    if (!res.ok) return res.error.message;
    setDialog(null);
    const due = formatDate(new Date(res.data.dueAt));
    toast(
      res.data.status === "already-open"
        ? `A request is already open, due ${due}.`
        : kind === "export"
          ? `Export requested. The customer gets a download link by email when it's ready (due ${due}).`
          : `Deletion request opened, due ${due}.`,
      "success",
    );
    router.refresh();
    return null;
  }

  /** The erasure itself; MFA_REQUIRED opens the step-up and comes back here after it. */
  async function erase(memberId: string): Promise<Problem> {
    const res = await eraseCustomerAction({ userId, memberId });
    if (!res.ok) {
      if (res.error.code === "MFA_REQUIRED") {
        setTyped(memberId);
        setDialog("step-up");
        return null;
      }
      const problem = problemOf(res.error);
      // The erase dialog's typed field is the "code" field of the reason dialog.
      return res.error.fieldErrors?.["memberId"]
        ? { message: problem.message, on: "code" }
        : { message: res.error.message, on: "code" };
    }
    setDialog(null);
    setTyped("");
    toast("Erasure started. It finishes in a minute or two.", "success");
    router.refresh();
    return null;
  }

  return (
    <div className="flex flex-col gap-2">
      <Button
        block
        variant="ghost"
        size={46}
        celebrate={false}
        disabled={exportOpen}
        onClick={() => {
          setDialog("export");
        }}
        data-testid="customer-export"
      >
        {exportOpen ? "Export in progress" : "Prepare a data export"}
      </Button>
      <Button
        block
        variant="ghost"
        size={46}
        celebrate={false}
        disabled={deletionOpen}
        onClick={() => {
          setDialog("deletion");
        }}
        data-testid="customer-deletion"
      >
        {deletionOpen ? "Deletion request open" : "Open a deletion request"}
      </Button>
      {canErase && deletionOpen ? (
        <Button
          block
          variant="destructive"
          size={46}
          onClick={() => {
            setDialog("erase");
          }}
          data-testid="customer-erase"
        >
          Erase now
        </Button>
      ) : null}

      <ConfirmDialog
        open={dialog === "export"}
        title={`Prepare a data export for ${who}?`}
        description="We build a file of everything we hold about them and email the customer a download link (7 days, at most 5 downloads). Admins can't download it."
        confirm="Prepare export"
        testId="export"
        onClose={() => {
          setDialog(null);
        }}
        run={() => openRequest("export")}
      />
      <ConfirmDialog
        open={dialog === "deletion"}
        title={`Open a deletion request for ${who}?`}
        description="It's due within 30 days. An admin owner then erases the account: their name, email and phone go, and their points history stays without them."
        confirm="Open request"
        testId="deletion"
        onClose={() => {
          setDialog(null);
        }}
        run={() => openRequest("deletion")}
      />
      <EraseDialog
        open={dialog === "erase"}
        who={who}
        confirmWith={confirmWith}
        onClose={() => {
          setDialog(null);
        }}
        submit={erase}
      />
      <StepUpDialog
        open={dialog === "step-up"}
        description="Erasing can't be undone. Enter the code from your authenticator app."
        confirm="Confirm and erase"
        destructive
        testId="erase-step-up"
        verify={(proof) => stepUpForEraseAction({ userId, ...proof })}
        onClose={() => {
          setTyped("");
          setDialog(null);
        }}
        onConfirmed={async () => {
          const problem = await erase(typed);
          if (problem) {
            setDialog(null);
            toast(problem.message, "error");
          }
        }}
      />
    </div>
  );
}

/** The erase step: the reason dialog's typed-confirmation field, without a reason (the request is the reason). */
function EraseDialog({
  open,
  who,
  confirmWith,
  onClose,
  submit,
}: {
  open: boolean;
  who: string;
  confirmWith: { kind: "member" | "email"; value: string };
  onClose: () => void;
  submit: (typed: string) => Promise<Problem>;
}): React.JSX.Element {
  return (
    <ReasonDialog
      open={open}
      title={`Erase ${who}?`}
      description="This can't be undone. Their name, email, phone and birthday are removed, they're signed out everywhere, live codes are voided and open requests cancelled. Points history stays, without them. Backups age out within 35 days."
      confirm="Continue"
      destructive
      testId="erase"
      withoutReason
      confirmCode={confirmWith.value}
      confirmLabel={
        confirmWith.kind === "member" ? "Member ID to confirm" : "Email address to confirm"
      }
      confirmHint={
        confirmWith.kind === "member"
          ? `Type their member ID, ${confirmWith.value}.`
          : "Type their email address, as shown on this page."
      }
      onClose={onClose}
      submit={(_reason, typed) => submit(typed ?? "")}
    />
  );
}
