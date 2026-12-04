import { CustomersLookup } from "@/features/admin/customers/CustomersLookup";
import { gateAdminRoute } from "@/server/portal/gate";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Customers" };
export const dynamic = "force-dynamic";

/**
 * Admin Customers (P2-13, PRODUCT §16; plan docs/phases/P2-13-plan.md §2, §8): admin owner and support (other roles
 * get the not-allowed page). Nothing is read until the admin searches: the lookup runs through an action, so a
 * typed email or phone number never lands in a URL, and every search is limited and audited.
 */
export default async function AdminCustomersPage(): Promise<React.JSX.Element> {
  await gateAdminRoute("/admin/customers");
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Customers</h1>
        <p className="text-body text-ink-2">
          Find a customer by name, email, mobile number or member ID. Open one to see their
          memberships and requests, or to block their account.
        </p>
      </div>
      <CustomersLookup />
    </div>
  );
}
