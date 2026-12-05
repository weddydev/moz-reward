import { AlertsSeen } from "@/features/feedback/AlertsSeen";
import { PlaceholderPage } from "@/features/portal/PlaceholderPage";
import { gateShopRoute } from "@/server/portal/gate";
import { feedbackAlerts } from "@/server/portal/shell";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Feedback" };

export default async function ShopFeedbackPage(): Promise<React.JSX.Element> {
  const { principal, shopId, viewAs } = await gateShopRoute("/dashboard/feedback");
  const unread = viewAs ? 0 : await feedbackAlerts(principal, shopId);
  return (
    <>
      <AlertsSeen shopId={shopId} unread={unread} />
      <PlaceholderPage
        title="Feedback"
        message="Private feedback from your customers will show here."
      />
    </>
  );
}
