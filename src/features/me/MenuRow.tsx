import { ChevronRight, type LucideIcon } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Icon } from "@/components/ui/Icon";

/** The row's look, shared with a row that is a button (Install app, P5-03). */
export const MENU_ROW =
  "pressable touch-manipulation hover:text-ink flex min-h-14 items-center gap-3 py-2";

export function MenuRowBody({
  icon,
  title,
  detail,
}: {
  icon: LucideIcon;
  title: string;
  detail: string;
}): React.JSX.Element {
  return (
    <>
      <Icon icon={icon} size={20} className="text-ink-2 shrink-0" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-body font-semibold">{title}</span>
        <span className="text-small text-ink-2">{detail}</span>
      </span>
      <Icon icon={ChevronRight} size={18} className="text-ink-2 shrink-0" />
    </>
  );
}

/**
 * One row of Me's menu (fix-qa-1212 Customer 5's Settings row, generalised for P5-01): an icon, a title and a line
 * saying what is there, and a chevron; at least 56 px tall, so a thumb hits it. A forward page transition.
 */
export function MenuRow({
  href,
  icon,
  title,
  detail,
  testId,
}: {
  href: string;
  icon: LucideIcon;
  title: string;
  detail: string;
  testId?: string;
}): React.JSX.Element {
  return (
    <TransitionLink href={href} direction="forward" className={MENU_ROW} data-testid={testId}>
      <MenuRowBody icon={icon} title={title} detail={detail} />
    </TransitionLink>
  );
}
