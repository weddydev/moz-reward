import { ShieldAlert } from "lucide-react";
import { Icon } from "@/components/ui/Icon";
import { AGE_MESSAGES, DELETE_ACCOUNT_PATH } from "@/lib/age";

/** Where the answer left the customer: still asking, or refused (under 18, or under 13 with its own words). */
export type AgeRefusal = "under_18" | "under_13";

/** The under-18 (or under-13) message: the same for a fresh answer and for an account still locked by one. */
export function AgeRefused({
  refusal,
  testId = "age-refused",
}: {
  refusal: AgeRefusal;
  testId?: string;
}): React.JSX.Element {
  return (
    <div className="flex items-start gap-3" role="status" data-testid={testId}>
      <Icon icon={ShieldAlert} size={24} className="text-gold-deep mt-0.5 shrink-0" />
      {refusal === "under_13" ? (
        <p className="text-body" data-testid="age-under-13">
          {AGE_MESSAGES.under13}{" "}
          <a href={DELETE_ACCOUNT_PATH} className="font-semibold underline underline-offset-2">
            How to delete your account
          </a>
        </p>
      ) : (
        <p className="text-body" data-testid="age-under-18">
          {AGE_MESSAGES.under18}
        </p>
      )}
    </div>
  );
}
