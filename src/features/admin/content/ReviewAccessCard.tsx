"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { ConfirmDialog } from "@/features/admin/customers/ConfirmDialog";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { formatDateTime } from "@/lib/format-date";
import {
  isReviewAccessBlock,
  REVIEW_ACCESS_WHY,
  type ReviewAccessCardData,
} from "@/lib/review-access";
import { useFlagSwitch } from "./use-flag-switch";

/**
 * "Google Play reviewers" on Content settings (W7, C-327; `docs/plans/review-account.md` A3, A10). The server says
 * whether the sign-in is open and until when (`readReviewAccessCard`): the 14 days and the review code are its to
 * judge, so `useFlagSwitch` only sends the change here and its own "on" is never shown. The admin owner turns it on,
 * off, or renews it (the same change as turning it on), each after a confirmation; a moderator reads the state.
 */

type Ask = "on" | "off" | "renew";
const ASK: Record<Ask, { title: string; description: string; confirm: string; done: string }> = {
  on: {
    title: "Let Google's reviewers in?",
    description:
      "Anyone with the review email and code can sign in to the test account for the next 14 days. Do this just before you send the app to Google Play.",
    confirm: "Turn on",
    done: "Google's reviewers can sign in for 14 days.",
  },
  off: {
    title: "Turn the reviewers' sign-in off?",
    description:
      "A reviewer who is signed in is signed out at once, and nobody can use the test account until you turn it on again.",
    confirm: "Turn off",
    done: "The reviewers' sign-in is off.",
  },
  renew: {
    title: "Renew for 14 days?",
    description:
      "The 14 days start again from now. Do this only while Google is still reviewing the app.",
    confirm: "Renew",
    done: "Renewed for 14 days from now.",
  },
};

function stateText(card: ReviewAccessCardData, sent: boolean | null): string {
  if (sent !== null) return sent ? "On. Checking until when…" : "Off";
  if (card.until !== null) return `Open until ${formatDateTime(new Date(card.until))}`;
  return card.state === "off" ? "Off" : "On, but closed";
}

export function ReviewAccessCard({ card }: { card: ReviewAccessCardData }): React.JSX.Element {
  const noteId = useId();
  const { flag, saving, set } = useFlagSwitch({
    key: "review_access",
    stored: card.state !== "off",
    env: null,
    problem: null,
    on: card.state === "open",
    version: card.version,
  });
  const [open, setOpen] = useState(false);
  // Kept while the dialog closes, so its words don't change under the reader.
  const [asked, setAsked] = useState<Ask>("on");
  const ask = (what: Ask): void => {
    setAsked(what);
    setOpen(true);
  };

  const on = flag.stored === true;
  /** What was just stored, until the refreshed page brings the server's own answer. */
  const sent = flag.version === card.version ? null : on;
  const blocked = isReviewAccessBlock(card.reason);
  const why = sent === null && card.reason !== null ? REVIEW_ACCESS_WHY[card.reason] : null;
  const status = (
    <p className="text-small text-ink-2">
      Now: <strong data-testid="review-access-state">{stateText(card, sent)}</strong>
      {why === null ? null : <span data-testid="review-access-why">. {why}</span>}
    </p>
  );

  return (
    <SettingsCard
      title="Google Play reviewers"
      description="Lets Google's app reviewers sign in to one made-up test account. Turn it on only around a Google Play submission; it turns itself off after 14 days."
      testId="review-access-card"
      footer={
        card.editable && on ? (
          <Button
            variant="orbit"
            celebrate={false}
            disabled={saving || blocked}
            aria-describedby={noteId}
            onClick={() => {
              ask("renew");
            }}
            data-testid="review-access-renew"
          >
            Renew for 14 days
          </Button>
        ) : undefined
      }
    >
      {card.editable ? (
        <div className="flex flex-col gap-1">
          <Switch
            label="Reviewers can sign in"
            checked={on}
            // Turning it off is never locked: it also holds for whenever the server's settings change.
            disabled={saving || (blocked && !on)}
            errorId={noteId}
            onCheckedChange={(next) => {
              ask(next ? "on" : "off");
            }}
          />
          <div id={noteId}>{status}</div>
        </div>
      ) : (
        <>
          {status}
          <p className="text-small text-ink-2" data-testid="review-access-read-only">
            Only an admin owner can change this.
          </p>
        </>
      )}
      <ConfirmDialog
        open={open}
        title={ASK[asked].title}
        description={ASK[asked].description}
        confirm={ASK[asked].confirm}
        destructive={asked === "off"}
        testId="review-access"
        onClose={() => {
          setOpen(false);
        }}
        run={async () => {
          const problem = await set(asked !== "off", ASK[asked].done);
          if (problem === null) setOpen(false);
          return problem;
        }}
      />
    </SettingsCard>
  );
}
