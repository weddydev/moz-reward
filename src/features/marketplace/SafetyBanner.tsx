import { ShieldCheck } from "lucide-react";
import { Icon } from "@/components/ui/Icon";

/**
 * The safety line every Market screen carries (PRODUCT §13, COMPLIANCE §4). A file of its own (P5-14): imported from
 * `MarketPage`, it brought the home page's list and search code to every other Market page.
 */
export function SafetyBanner({ compact = false }: { compact?: boolean }): React.JSX.Element {
  return (
    <aside
      className="bg-champagne text-ink flex items-start gap-3 rounded-lg px-4 py-3"
      data-testid="market-safety"
      aria-label="Stay safe"
    >
      <Icon icon={ShieldCheck} size={24} className="mt-0.5" />
      <div className="flex flex-col gap-0.5">
        <p className="text-body font-semibold">Meet in public. Never pay in advance.</p>
        {compact ? null : (
          <p className="text-small">
            Look at the item before you pay, and never share bank or card details.
          </p>
        )}
      </div>
    </aside>
  );
}
