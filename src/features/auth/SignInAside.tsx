import { Crown } from "lucide-react";
import { Icon } from "@/components/ui/Icon";
import { Ingot } from "@/components/ui/Ingot";

/**
 * The customer sign-in's left panel from 768 px (DESIGN §15 screen 2: "ivory panel with ingot illustration left,
 * sign-in card right"): the brand, the promise and a full ingot. The ingot is the static picture (no pour, no
 * wave), so reduced motion has nothing to stop; it is decorative, as the text beside it says it all.
 */
export function SignInAside(): React.JSX.Element {
  return (
    <div
      className="bg-ivory flex flex-col gap-5 rounded-[var(--r-lg)] p-8 lg:p-10"
      data-testid="sign-in-aside"
    >
      <p className="font-display text-h3 flex items-center gap-2">
        <Icon icon={Crown} size={24} className="text-gold-deep" />
        Moz Rewards
      </p>
      {/* Not a heading: the card's "Sign in" stays the page's first and only h1. */}
      <p className="text-display text-balance">One account for every shop you love.</p>
      <span aria-hidden="true" className="bg-gold h-[3px] w-24 rounded-full" />
      <p className="text-body text-ink-2 max-w-[40ch]">
        Join once, collect gold, earn rewards and unlock special offers at cafés, restaurants, shops
        and hotels across the UK.
      </p>
      <Ingot gold={1000} size={1000} decorative className="mx-auto mt-4 max-w-[280px]" />
    </div>
  );
}
