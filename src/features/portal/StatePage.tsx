import { Compass } from "lucide-react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { buttonClasses } from "@/components/ui/button-classes";
import { PORTAL_ROOT, type Portal, routeByPath } from "./routes";
import { StateBody, type StateBodyProps } from "./StateBody";

/**
 * A whole-page state (P0-12): the 403 page, a not-found page. One icon, one heading, one line, one way on.
 * `as="main"` when it stands alone (it is then the skip link's target); inside a portal shell the shell's
 * `<main>` already wraps it.
 */
export function StatePage({
  action,
  ...props
}: StateBodyProps & { action: { href: string; label: string } }): React.JSX.Element {
  return (
    <StateBody {...props}>
      <TransitionLink href={action.href} className={buttonClasses({ className: "mt-2" })}>
        {action.label}
      </TransitionLink>
    </StateBody>
  );
}

export const NOT_FOUND_TITLE = "We can't find that page";
export const NOT_FOUND_MESSAGE = "The link may be old, or the page may have moved.";

/** Not-found inside a portal shell: the way on is the portal's first page. */
export function PortalNotFound({ portal }: { portal: Portal }): React.JSX.Element {
  const root = PORTAL_ROOT[portal];
  return (
    <StatePage
      page="not-found"
      icon={Compass}
      title={NOT_FOUND_TITLE}
      message={NOT_FOUND_MESSAGE}
      action={{ href: root, label: `Back to ${routeByPath(root)?.label ?? "the start"}` }}
    />
  );
}
