import Link from "next/link";
import { CustomersLookup } from "@/features/admin/customers/CustomersLookup";
import { OpenRecovery } from "@/features/admin/customers/OpenRecovery";
import { shopCountriesForRequest } from "@/server/demo-mode";
import { gateAdminRoute } from "@/server/portal/gate";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Customers" };
export const dynamic = "force-dynamic";

/**
 * Admin Customers (P2-13, PRODUCT §16; plan docs/phases/P2-13-plan.md §2, §8): admin owner and support (other roles
 * get the not-allowed page). Nothing is read until the admin searches: the lookup runs through an action, so a
 * typed email or phone number never lands in a URL, and every search is limited and audited. Recovery of a lost
 * account starts here too (the customer's proofs are typed, never copied from their page; plan §4).
 */
export default async function AdminCustomersPage(): Promise<React.JSX.Element> {
  await gateAdminRoute("/admin/customers");
  // The hint only: the look-ups take a stored number from any of the countries, on or off (IC-1, M2).
  const phonesAbroad = (await shopCountriesForRequest()).length > 1;
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Customers</h1>
        <p className="text-body text-ink-2">
          Find a customer by name, email, mobile number or member ID. Open one to see their
          memberships and requests, or to block their account.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <OpenRecovery phonesAbroad={phonesAbroad} />
        <Link
          href="/admin/customers/requests"
          className="text-small pressable hit-44 inline-flex min-h-[46px] items-center font-semibold underline underline-offset-2"
          data-testid="customer-requests-link"
        >
          Data requests by due date
        </Link>
      </div>
      <CustomersLookup phonesAbroad={phonesAbroad} />
    </div>
  );
}
