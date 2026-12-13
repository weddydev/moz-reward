import { User } from "lucide-react";
import { cx } from "@/lib/cx";
import { initialsOf } from "@/lib/initials";
import { Icon } from "./Icon";

export const AVATAR_SIZE = {
  32: "size-8 text-caption",
  40: "size-10 text-small",
  56: "size-14 text-body",
} as const;

export type AvatarSize = keyof typeof AVATAR_SIZE;

/** The round avatar's frame: decorative, or named for assistive tech when `labelled` (shared with `Avatar`). */
export function avatarFrameProps({
  name,
  size,
  labelled,
  className,
}: {
  name?: string | undefined;
  size: AvatarSize;
  labelled: boolean;
  className?: string | undefined;
}): React.HTMLAttributes<HTMLSpanElement> {
  return {
    ...(labelled && name ? { role: "img", "aria-label": name } : { "aria-hidden": true }),
    className: cx(
      "bg-champagne text-ink relative inline-grid shrink-0 place-items-center overflow-hidden rounded-full font-semibold select-none",
      AVATAR_SIZE[size],
      className,
    ),
  };
}

/** What a photo-less avatar shows: the initials, or a generic person icon when there is no name either. */
export function avatarInitials(name: string | undefined, size: AvatarSize): React.ReactNode {
  const initials = initialsOf(name ?? "");
  return initials ? (
    initials
  ) : (
    <Icon icon={User} size={size === 32 ? 16 : size === 40 ? 20 : 24} className="text-ink-2" />
  );
}

/**
 * `Avatar` without a photo, as a server component: the same frame and initials, none of the photo code (`next/image`,
 * ~5 KB gzip) in the route's initial JS (P4-10 criterion 6: the Market seller card never has a photo).
 */
export function InitialsAvatar({
  name,
  size = 40,
  labelled = false,
  className,
}: {
  name?: string | undefined;
  size?: AvatarSize;
  labelled?: boolean;
  className?: string;
}): React.JSX.Element {
  return (
    <span {...avatarFrameProps({ name, size, labelled, className })}>
      {avatarInitials(name, size)}
    </span>
  );
}
