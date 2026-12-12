import "@/features/portal/shell/customer-shell.css";
import { PushRebind } from "@/features/notifications/PushRebind";
import { PortalShell } from "@/features/portal/PortalShell";
import { customerNav } from "@/features/portal/routes";
import { CustomerRealtime } from "@/features/realtime/CustomerRealtime";
import { FeedbackSender } from "@/features/reviews/FeedbackSender";
import { QueuedRequestSender } from "@/features/shop/QueuedRequestSender";
import { gateMarketplaceLayout, gatePortalLayout } from "@/server/portal/gate";
import { shellChrome } from "@/server/portal/shell";

/**
 * Customer portal layout (P0-12). The gate runs before anything renders: a signed-in page sends visitors to
 * sign in with no shell or nav (customer routes never answer 403). Layouts don't re-render on navigation, so every page calls its own gate as well.
 * P1-10: the layout holds the one realtime stream of the customer pages (it survives navigation).
 */
export default async function CustomerLayout({
  children,
}: {
  children: React.ReactNode;
}): Promise<React.JSX.Element> {
  // P4-01: the Market's flag first (off: its pages are a real 404, and the nav has no Market).
  const market = await gateMarketplaceLayout();
  const gate = await gatePortalLayout("customer");
  const chrome = await shellChrome("customer", gate);
  return (
    <>
      {/* P1-10: realtime hints refresh the signed-in pages (outside the shell: renders nothing visible). */}
      {gate.principal ? <CustomerRealtime /> : null}
      {/* P1-11: sends "Request points" taps queued while offline, with their keys, once back online. */}
      {gate.principal ? <QueuedRequestSender userId={gate.principal.userId} /> : null}
      {gate.principal ? <FeedbackSender userId={gate.principal.userId} /> : null}
      {/* P3-07: ties this browser's push subscription to the current session (MUST 7). */}
      {gate.principal ? <PushRebind /> : null}
      <PortalShell nav={customerNav(market)} chrome={chrome}>
        {children}
      </PortalShell>
    </>
  );
}
