import Link from "next/link";
import { buttonClasses } from "@/components/ui/button-classes";
import { StateMark } from "./StateMark";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export type StateBodyProps = {
  as?: "main" | "div";
  /** `data-page` value, for tests and analytics. */
  page: string;
  icon: LucideIcon;
  title: string;
  message: string;
};

/** `StatePage`'s body without its link: the caller passes the way on. */
export function StateBody({
  as: Tag = "div",
  page,
  icon,
  title,
  message,
  children,
}: StateBodyProps & { children: ReactNode }): React.JSX.Element {
  return (
    <Tag
      {...(Tag === "main" ? { id: "main" } : {})}
      data-page={page}
      data-state-body=""
      className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center gap-4 px-5 py-16 text-center"
    >
      <StateMark icon={icon} />
      <h1 className="text-h1">{title}</h1>
      <p className="text-body text-ink-2">{message}</p>
      {children}
    </Tag>
  );
}

/**
 * A whole-page state outside every portal shell (the root not-found and 403 pages, the shop landing's own states)
 * with a plain `next/link` (P2-16). Those boundaries load with every public page, and `StatePage`'s
 * `TransitionLink` pulled the wipe and navigation code (7.8 KB gzip) into the shop landing's and `/join`'s
 * initial JS; inside a shell `StatePage` keeps it (the shell loads it anyway).
 */
export function StandaloneStatePage({
  action,
  ...props
}: StateBodyProps & { action: { href: string; label: string } }): React.JSX.Element {
  return (
    <StateBody {...props}>
      <Link href={action.href} className={buttonClasses({ className: "mt-2" })}>
        {action.label}
      </Link>
    </StateBody>
  );
}
