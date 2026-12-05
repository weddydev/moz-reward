import { Star } from "lucide-react";
import { Icon } from "@/components/ui/Icon";

/** A rating already given (`StarRating` is the control). */
export function Stars({ stars }: { stars: number }): React.JSX.Element {
  return (
    <span
      role="img"
      aria-label={`${String(stars)} out of 5 stars`}
      className="text-gold-deep inline-flex shrink-0 gap-0.5"
    >
      {[1, 2, 3, 4, 5].map((n) => (
        <Icon
          key={n}
          icon={Star}
          size={18}
          {...(n <= stars ? { className: "fill-current" } : {})}
        />
      ))}
    </span>
  );
}
