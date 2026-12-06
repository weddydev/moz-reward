import { notFound } from "next/navigation";
import { InboxView } from "@/features/notifications/InboxView";
import { requireCustomer } from "@/server/authz";
import { gateCustomerRoute } from "@/server/portal/gate";
import { loadInbox, loadInboxItem, parseInboxSearch } from "@/server/services/notification-inbox";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Notifications" };

/**
 * The customer's notification inbox (P3-07; DESIGN §15 screen 13). The URL holds the filter (an enum), the page cursor
 * and the opened row (`?id=`); an id that isn't the caller's gets the same 404 as one that doesn't exist (MUST 14).
 * Rendered per request: rows and counts change with every notice.
 */
export default async function NotificationsPage({
  searchParams,
}: PageProps<"/notifications">): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/notifications");
  const scope = await requireCustomer(principal);
  const { filter, before, id } = parseInboxSearch(await searchParams);
  const [page, selected] = await Promise.all([
    loadInbox(scope, { filter, before }),
    id ? loadInboxItem(scope, id) : null,
  ]);
  if (id && !selected) notFound();
  return (
    <InboxView
      filter={filter}
      items={page.items}
      unread={page.unread}
      selected={selected}
      next={page.next}
      paged={before !== null}
      now={new Date().toISOString()}
    />
  );
}
