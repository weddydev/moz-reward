import { Store } from "lucide-react";
import { StatePage } from "@/features/portal/StatePage";
import { MARKET_UK_ONLY } from "@/lib/marketplace/listing-fields";

/** A staff or admin account can't sell (DECISIONS 10 Dec step C (1)): one page says so. */
export function NotASellerAccount(): React.JSX.Element {
  return (
    <StatePage
      page="market-not-seller"
      icon={Store}
      title="Selling is for customer accounts"
      message="Shop team and admin accounts can browse the Market but can't post listings."
      action={{ href: "/market", label: "Back to the Market" }}
    />
  );
}

/** IC-4: every shop this customer has joined is outside the UK, where the Market isn't open. */
export function MarketUkOnly(): React.JSX.Element {
  return (
    <StatePage
      page="market-uk-only"
      icon={Store}
      title="Not open where you are"
      message={MARKET_UK_ONLY}
      action={{ href: "/offers", label: "See offers" }}
    />
  );
}
