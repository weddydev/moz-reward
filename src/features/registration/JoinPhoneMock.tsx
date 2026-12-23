import { ChevronRight, Crown, Gift, Receipt, Tag } from "lucide-react";
import { Icon } from "@/components/ui/Icon";
import { Ingot } from "@/components/ui/Ingot";

const ROWS = [
  { icon: Tag, label: "Offers" },
  { icon: Receipt, label: "Receipts" },
  { icon: Gift, label: "My rewards" },
] as const;

/**
 * Shop registration's phone mock from 1024 px (DESIGN §15 screen 14: "benefits + phone mock left"): a customer's
 * wallet with the sample shop (DESIGN §15 sample data: ingot 720/1,000, "Free coffee & cake"), drawn small. A
 * picture only: hidden from assistive tech, nothing in it can be pressed, and static (no motion to reduce).
 */
export function JoinPhoneMock(): React.JSX.Element {
  return (
    <div
      aria-hidden="true"
      inert
      className="border-ink bg-ink mx-auto w-[260px] rounded-[40px] border-[10px] shadow-[0_40px_80px_-40px_color-mix(in_srgb,var(--obsidian)_60%,transparent)]"
      data-testid="join-phone-mock"
    >
      <div className="bg-surface flex h-[460px] flex-col gap-3 overflow-hidden rounded-[30px] px-4 pt-6 pb-4">
        <span className="font-display text-small flex items-center justify-center gap-1">
          <Icon icon={Crown} size={14} className="text-gold-deep" />
          Moz Rewards
        </span>
        <span className="font-display text-h2">My Wallet</span>
        <span className="bg-ivory flex flex-col gap-1 rounded-2xl p-3">
          <span className="text-small font-semibold">Brew &amp; Bloom Café</span>
          <span className="flex items-center gap-2">
            <span className="w-15 shrink-0">
              <Ingot gold={720} size={1000} decorative />
            </span>
            <span className="text-caption text-ink-2">720 / 1,000 gold</span>
          </span>
        </span>
        <span className="border-line flex flex-col rounded-2xl border p-3">
          <span className="text-small text-ink-2">Your next reward</span>
          <span className="text-small font-semibold">Free coffee &amp; cake</span>
        </span>
        {/* The rows share what is left of the screen, so none of it stays empty. */}
        <span className="flex flex-1 flex-col">
          {ROWS.map((r) => (
            <span
              key={r.label}
              className="border-line text-small flex flex-1 items-center gap-2 border-b py-2.5 last:border-b-0"
            >
              <Icon icon={r.icon} size={16} className="text-gold-deep" />
              <span className="flex-1">{r.label}</span>
              <Icon icon={ChevronRight} size={14} className="text-ink-3" />
            </span>
          ))}
        </span>
      </div>
    </div>
  );
}
