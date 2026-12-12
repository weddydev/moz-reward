import { CustomerScanner } from "@/features/scan/CustomerScanner";
import { gateCustomerRoute } from "@/server/portal/gate";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Scan" };

/** The customer's scanner (fix-qa-1212 Customer 7): a shop's QR or its code opens that shop's page. */
export default async function ScanPage(): Promise<React.JSX.Element> {
  await gateCustomerRoute("/scan");
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8">
      <h1 className="text-h1">Scan</h1>
      <CustomerScanner />
    </div>
  );
}
