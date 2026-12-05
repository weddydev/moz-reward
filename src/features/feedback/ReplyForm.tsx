"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { TextArea } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { NOTE_MAX } from "@/lib/feedback";
import { replyToFeedbackAction } from "./actions";

/** The one reply. `titleId`: the heading that takes focus when the reply replaces this form. */
export function ReplyForm({
  shopId,
  feedbackId,
  titleId,
}: {
  shopId: string;
  feedbackId: string;
  titleId: string;
}): React.JSX.Element {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [problem, setProblem] = useState({ text: "", tries: 0 });
  const fail = (text: string): void => {
    setProblem((p) => ({ text, tries: p.tries + 1 }));
  };

  const send = async (body: string): Promise<void> => {
    const res = await replyToFeedbackAction({ shopId, feedbackId, body }).catch(() => null);
    if (!res) {
      fail(networkErrorMessage());
      return;
    }
    if (!res.ok && res.error.code !== "CONFLICT") {
      fail(res.error.fieldErrors?.["body"]?.[0] ?? res.error.message);
      return;
    }
    // A conflict means the page is out of date: a colleague replied, or the customer left.
    if (res.ok) toast("Reply sent.", "success");
    else toast(res.error.message, "error");
    document.getElementById(titleId)?.focus();
    start(() => {
      router.refresh();
    });
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const body = (new FormData(e.currentTarget).get("body") as string).trim();
        if (!body) {
          fail("Write your reply first.");
          return;
        }
        setProblem((p) => ({ ...p, text: "" }));
        start(() => send(body));
      }}
    >
      {/* Uncontrolled, so text typed before hydration stays (KI-137). */}
      <TextArea
        name="body"
        label="Your reply"
        dir="auto"
        maxLength={NOTE_MAX}
        hint={`Up to ${String(NOTE_MAX)} characters. You can reply once, and it can't be changed.`}
        error={problem.text || undefined}
        errorKey={problem.tries}
      />
      <Button type="submit" size={46} celebrate={false} loading={busy} className="self-start">
        Send reply
      </Button>
    </form>
  );
}
