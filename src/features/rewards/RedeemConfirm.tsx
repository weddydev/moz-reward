"use client";

import { Gift } from "lucide-react";
import { useState } from "react";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { LiquidChoice } from "@/components/ui/LiquidChoice";
import { useHydrated } from "@/lib/use-hydrated";
import { type CodeKind, ConfirmCodeForm } from "./ConfirmCodeForm";

/** "Redeem a code" on the Requests page: a customer's reward code (P1-16) or claimed offer (P3-06). */
export function RedeemConfirm({ shopId }: { shopId: string }): React.JSX.Element {
  const [kind, setKind] = useState<CodeKind>("reward");
  const hydrated = useHydrated();
  return (
    <Card
      className="flex flex-col gap-3 p-5"
      data-testid="redeem-confirm"
      data-hydrating={hydrated ? undefined : ""}
    >
      <h2 className="text-h3 flex items-center gap-2">
        <Icon icon={Gift} className="text-gold-deep" />
        Redeem a code
      </h2>
      <LiquidChoice<CodeKind>
        label="What the code is for"
        className="max-w-xs"
        value={kind}
        onChange={setKind}
        options={[
          { value: "reward", label: "Reward" },
          { value: "offer", label: "Offer" },
        ]}
      />
      <ConfirmCodeForm key={kind} shopId={shopId} kind={kind} />
    </Card>
  );
}
