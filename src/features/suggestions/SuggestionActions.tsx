"use client";

import { PencilLine, Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { SidePanel } from "@/components/ui/SidePanel";
import { toast } from "@/components/ui/Toast";
import { callAction } from "@/features/offers/call-action";
import { type FieldErrors, firstErrors } from "@/features/offers/editor-model";
import type { SuggestionDraft } from "@/lib/suggestions";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { sendSuggestionAction, skipSuggestionAction } from "./actions";
import { DraftFieldset } from "./DraftFieldset";
import { type DraftFields, draftFromFields, fieldsOf, sendToast } from "./view";

type Busy = "send" | "skip" | "edit" | null;

/**
 * Send / Edit and send / Skip on one suggestion (P3-10, PRODUCT §10 "Owner chooses"). Rendered for the owner only;
 * the actions check again. `sendLock` / `skipLock`: the plan's reason a control is paused (restricted shop), or null.
 * A send that the member no longer accepts comes back "Not sent" and says so; the page then lists it under the latest
 * decisions.
 */
export function SuggestionActions({
  shopId,
  suggestionId,
  name,
  draft,
  sendLock,
  skipLock,
}: {
  shopId: string;
  suggestionId: string;
  name: string;
  draft: SuggestionDraft;
  sendLock: string | null;
  skipLock: string | null;
}): React.JSX.Element {
  const router = useRouter();
  const [busy, setBusy] = useState<Busy>(null);
  const [, start] = useTransition();
  const [editing, setEditing] = useState(false);
  const [fields, setFields] = useState<DraftFields>(() => fieldsOf(draft));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const Overlay = desktop ? SidePanel : BottomSheet;

  const refresh = (): void => {
    start(() => {
      router.refresh();
    });
  };

  const send = async (edit: boolean): Promise<void> => {
    if (busy) return;
    setBusy(edit ? "edit" : "send");
    const res = await callAction(() =>
      sendSuggestionAction({ shopId, suggestionId, edit: edit ? draftFromFields(fields) : null }),
    );
    setBusy(null);
    if (res.ok) {
      const t = sendToast(res.data);
      toast(t.message, t.tone);
      setEditing(false);
      refresh();
      return;
    }
    if (edit && res.error.code === "VALIDATION") {
      const found = firstErrors(res.error.fieldErrors);
      setErrors(found);
      setTries((n) => n + 1);
      setFormError(
        Object.keys(found).some((k) => k.startsWith("edit.")) ? null : res.error.message,
      );
      return;
    }
    toast(res.error.message, "error");
    // Someone else decided it, or it's gone: the page is out of date.
    if (res.error.code === "CONFLICT" || res.error.code === "NOT_FOUND") {
      setEditing(false);
      refresh();
    }
  };

  const skip = async (): Promise<void> => {
    if (busy) return;
    setBusy("skip");
    const res = await callAction(() => skipSuggestionAction({ shopId, suggestionId }));
    setBusy(null);
    if (res.ok) toast(res.data.message, "success");
    else toast(res.error.message, "error");
    if (res.ok || res.error.code === "CONFLICT" || res.error.code === "NOT_FOUND") refresh();
  };

  return (
    <div className="flex flex-wrap gap-2" data-testid="suggestion-actions">
      <Button
        size={46}
        icon={<Icon icon={Send} size={18} />}
        celebrate={false}
        loading={busy === "send"}
        disabled={sendLock !== null || (busy !== null && busy !== "send")}
        onClick={() => void send(false)}
        data-testid="suggestion-send"
      >
        Send
      </Button>
      <Button
        size={46}
        variant="orbit"
        icon={<Icon icon={PencilLine} size={18} />}
        disabled={sendLock !== null || busy !== null}
        onClick={() => {
          setFields(fieldsOf(draft));
          setErrors({});
          setFormError(null);
          setEditing(true);
        }}
        data-testid="suggestion-edit"
      >
        Edit and send
      </Button>
      <Button
        size={46}
        variant="ghost"
        loading={busy === "skip"}
        disabled={skipLock !== null || (busy !== null && busy !== "skip")}
        onClick={() => void skip()}
        data-testid="suggestion-skip"
      >
        Skip
      </Button>
      <Overlay
        open={editing}
        onClose={() => {
          if (busy !== "edit") setEditing(false);
        }}
        historyBack
        title="Edit and send"
        description={`A private offer to ${name}`}
      >
        {editing ? (
          <form
            noValidate
            className="flex flex-col gap-4"
            data-testid="suggestion-edit-form"
            onSubmit={(e) => {
              e.preventDefault();
              void send(true);
            }}
          >
            <DraftFieldset
              value={fields}
              onChange={setFields}
              errors={errors}
              prefix="edit."
              tries={tries}
              testId="suggestion-draft"
            />
            <p className="text-small text-ink-2">
              Goes only if they still accept offers from you. They can accept or skip it.
            </p>
            {formError ? (
              <p role="alert" className="text-small text-danger">
                {formError}
              </p>
            ) : null}
            <Button
              type="submit"
              block
              celebrate={false}
              loading={busy === "edit"}
              data-testid="suggestion-edit-send"
            >
              Send offer
            </Button>
          </form>
        ) : null}
      </Overlay>
    </div>
  );
}
