import { ChevronLeft } from "lucide-react";
import { notFound } from "next/navigation";
import { TransitionLink } from "@/components/motion";
import { Icon } from "@/components/ui/Icon";
import { FeedbackDetail } from "@/features/feedback/FeedbackDetail";
import { INBOX_PATH } from "@/features/feedback/inbox";
import { gateShopRoute } from "@/server/portal/gate";
import { readShopCountry } from "@/server/repos/shop-settings";
import { listFeedback } from "@/server/services/feedback-inbox";
import { readPlanView } from "@/server/services/plan-guard";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Customer feedback" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function FeedbackDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const { shopId, scope, role, viewAs } = await gateShopRoute("/dashboard/feedback/[id]");
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const [{ rows }, planView, country] = await Promise.all([
    listFeedback(scope, { id, limit: 1 }),
    readPlanView(scope),
    readShopCountry(scope),
  ]);
  const row = rows[0];
  if (!row) notFound();
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8">
      {/* As tall as the shell's floating Scan button (from lg). */}
      <nav aria-label="Breadcrumb" className="flex items-center lg:min-h-14">
        <TransitionLink
          href={INBOX_PATH}
          className="text-body text-ink-2 hit-44 inline-flex items-center gap-1 hover:underline"
        >
          <Icon icon={ChevronLeft} size={18} />
          Feedback
        </TransitionLink>
      </nav>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <FeedbackDetail
          shopId={shopId}
          row={row}
          planLock={planView?.locks.edit ?? null}
          planLink={role === "owner"}
          viewAs={Boolean(viewAs)}
          country={country}
        />
      </div>
    </div>
  );
}
