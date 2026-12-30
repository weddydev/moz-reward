"use client";

import { ShieldAlert } from "lucide-react";
import { Checkbox } from "@/components/ui/Checkbox";
import { Icon } from "@/components/ui/Icon";
import { AGE_MESSAGES, DELETE_ACCOUNT_PATH } from "@/lib/age";
import { PRIVACY_PATH, TERMS_PATH } from "@/lib/legal-paths";

const LINK = "hit-44 inline-flex min-h-11 items-center underline underline-offset-2";

/** IC-4: the Terms of Use box, never ticked for the customer. Both pages open in a new tab: what was typed stays. */
export function JoinTerms({
  id,
  checked,
  onCheckedChange,
  error,
}: {
  id: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  error: string | undefined;
}): React.JSX.Element {
  return (
    <div className="flex flex-col">
      <Checkbox
        id={id}
        label="I agree to the Terms of Use"
        checked={checked}
        onCheckedChange={onCheckedChange}
        error={error}
        data-testid="join-terms"
      />
      <p className="text-small text-ink-2 pl-10">
        Read the{" "}
        <a href={TERMS_PATH} target="_blank" rel="noopener" className={LINK}>
          Terms of Use
        </a>{" "}
        and the{" "}
        <a href={PRIVACY_PATH} target="_blank" rel="noopener" className={LINK}>
          Privacy Policy
        </a>{" "}
        (open in a new tab).
      </p>
    </div>
  );
}

/**
 * IC-4: instead of the form once 18+ was needed and the answer was under it, or while an earlier answer locks the
 * question. A new account is told what is true for it (M6): nothing typed was kept, only the sign-in account.
 */
export function JoinAgeRefused({
  words,
  newAccount,
}: {
  words: string;
  newAccount: boolean;
}): React.JSX.Element {
  return (
    <div className="flex items-start gap-3" role="status" data-testid="join-age-refused">
      <Icon icon={ShieldAlert} size={24} className="text-gold-deep mt-0.5 shrink-0" />
      <div className="text-body flex min-w-0 flex-col gap-2">
        <p>{words}</p>
        {newAccount ? <p>{AGE_MESSAGES.nothingKept}</p> : null}
        {newAccount || words === AGE_MESSAGES.under13 ? (
          <a href={DELETE_ACCOUNT_PATH} className={`${LINK} self-start font-semibold`}>
            Delete your account
          </a>
        ) : null}
      </div>
    </div>
  );
}
