import { Megaphone } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";

/** The line above every broadcast: who it is from (the shop team reads it on their own dashboard). */
export const BROADCAST_FROM = "From Moz Rewards";

/**
 * A platform broadcast on the shop dashboard (P4-09; PRODUCT §16; plan docs/plans/p4-09.md §5): the newest live one,
 * above the plan banner, for the owner and staff alike (and an admin viewing as the shop, SHOULD 12). The admin's
 * composer previews with this same component, so the preview is the banner (component test: outerHTML equal).
 *
 * Text nodes only (MUST 7, plan §6 `<script>`): the title and body are React children, never markup, so a `<script>`
 * in a broadcast shows as those characters; the body's line breaks show through `whitespace-pre-line`. No link: a
 * broadcast can't hold one (`linkLike`), and the banner adds none.
 *
 * P4-C close: the dashboard's placed `Card` (DESIGN §6.1; design review MEDIUM 1, it was the retired flat surface) and
 * `role="note"` (design review LOW: it is there at load, so not a live status region; the composer's preview can then
 * stay open to assistive tech without reading each keystroke aloud).
 */
export function BroadcastBanner({
  title,
  body,
}: {
  title: string;
  body: string;
}): React.JSX.Element {
  return (
    <Card role="note" data-testid="broadcast-banner" className="flex items-start gap-3 p-4">
      <span
        aria-hidden="true"
        className="bg-champagne text-gold-deep grid size-9 shrink-0 place-items-center rounded-sm"
      >
        <Icon icon={Megaphone} size={18} />
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-caption text-ink-2">{BROADCAST_FROM}</p>
        <p
          className="text-body min-w-0 font-semibold [overflow-wrap:anywhere]"
          dir="auto"
          data-testid="broadcast-banner-title"
        >
          {title}
        </p>
        <p
          className="text-small text-ink-2 min-w-0 [overflow-wrap:anywhere] whitespace-pre-line"
          dir="auto"
          data-testid="broadcast-banner-body"
        >
          {body}
        </p>
      </div>
    </Card>
  );
}
