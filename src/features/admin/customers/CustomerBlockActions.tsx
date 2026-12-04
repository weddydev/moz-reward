"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import { problemOf, ReasonDialog } from "../ReasonDialog";
import { blockCustomerAction, unblockCustomerAction } from "./actions";
import { NO_NAME } from "./view";

/**
 * [P2-13 L8] The reason is in the customer's data export (DSAR block history, `repos/dsar.ts`), fraud blocks too, so
 * the admin is told before writing it (solicitor note H-23).
 */
const SEEN_IN_EXPORT =
  "The customer will see this reason if they ask for a copy of their data, so keep it factual.";

/**
 * Block / unblock on the admin customer page (P2-13, plan §3): admin owner and support, with a reason of 10–500
 * characters that stays in `account_blocks` (never in the audit row). Blocking signs the customer out everywhere
 * and refuses every new sign-in; their loyalty stays as it is. The page offers only the one that applies.
 */
export function CustomerBlockActions({
  userId,
  name,
  blocked,
}: {
  userId: string;
  name: string;
  blocked: boolean;
}): React.JSX.Element {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // An account with no name yet reads as "this account", never "Block No name yet?".
  const who = name === NO_NAME ? "this account" : name;
  const Who = name === NO_NAME ? "This account" : name;

  return (
    <>
      <Button
        block
        variant={blocked ? "molten" : "ghost"}
        size={46}
        celebrate={false}
        onClick={() => {
          setOpen(true);
        }}
        data-testid={blocked ? "customer-unblock" : "customer-block"}
      >
        {blocked ? "Unblock account" : "Block account"}
      </Button>
      <ReasonDialog
        open={open}
        title={blocked ? `Unblock ${who}?` : `Block ${who}?`}
        description={`${
          blocked
            ? "They can sign in again straight away. Their points and rewards are as they left them."
            : "They are signed out everywhere and can't sign in until you unblock them. Shops can't find them to award or redeem. Their points and rewards are kept."
        } ${SEEN_IN_EXPORT}`}
        confirm={blocked ? "Unblock account" : "Block account"}
        destructive={!blocked}
        testId={blocked ? "unblock" : "block"}
        onClose={() => {
          setOpen(false);
        }}
        submit={async (reason) => {
          const res = blocked
            ? await unblockCustomerAction({ userId, reason })
            : await blockCustomerAction({ userId, reason });
          if (!res.ok) return problemOf(res.error);
          setOpen(false);
          toast(blocked ? `${Who} can sign in again.` : `${Who} is blocked.`, "success");
          router.refresh();
          return null;
        }}
      />
    </>
  );
}
