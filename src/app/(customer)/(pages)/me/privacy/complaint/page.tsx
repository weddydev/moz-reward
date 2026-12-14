import { ChevronLeft } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { OPERATOR } from "@/content/legal/operator";
import { ComplaintForm } from "@/features/me/ComplaintForm";
import { requireCustomer } from "@/server/authz";
import { gateCustomerRoute } from "@/server/portal/gate";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Make a complaint about my data" };

/**
 * Me → Privacy and data → Make a complaint about my data (P5-01 step E, C-314; COMPLIANCE §2.5,
 * `docs/compliance/COMPLAINTS_PROCESS.md` §1–2): the in-app route beside the email one.
 */
export default async function ComplaintPage(): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/me/privacy/complaint");
  await requireCustomer(principal);
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-4 pt-6 pb-10 lg:px-8 lg:pt-10">
      <TransitionLink
        href="/me/privacy"
        direction="back"
        className="hit-44 text-small text-ink-2 inline-flex items-center gap-1 self-start font-semibold"
      >
        <Icon icon={ChevronLeft} size={18} /> Privacy and data
      </TransitionLink>
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Make a complaint about my data</h1>
        <p className="text-body text-ink-2">
          Tell us if you think we, or a shop using Moz Rewards, didn&apos;t handle your personal
          data properly. You can also email{" "}
          <span className="font-semibold wrap-anywhere">{OPERATOR.privacyEmail}</span>.
        </p>
      </div>
      <Card className="p-5 sm:p-6">
        <ComplaintForm />
      </Card>
    </div>
  );
}
