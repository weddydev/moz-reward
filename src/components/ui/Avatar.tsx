"use client";

import Image from "next/image";
import { useState } from "react";
import { initialsOf } from "@/lib/initials";
import { type AvatarSize, avatarFrameProps, avatarInitials } from "./InitialsAvatar";

/** First letter of the first and last words, upper-cased by locale ("Ólafur Arnalds" → "ÓA"). */
export { initialsOf };

/**
 * Round avatar: the photo; initials when there is no photo or it fails to load; a generic person icon when
 * there is no name either. Decorative by default (the name is next to it); `labelled` names it for
 * assistive tech when it stands alone. Never a photo: `InitialsAvatar` (a server component, no image code).
 */
export function Avatar({
  name,
  src,
  size = 40,
  labelled = false,
  className,
}: {
  name?: string | undefined;
  src?: string | undefined;
  size?: AvatarSize;
  labelled?: boolean;
  className?: string;
}): React.JSX.Element {
  const [failed, setFailed] = useState<string | null>(null);
  const showImage = src !== undefined && src !== "" && failed !== src;
  return (
    <span {...avatarFrameProps({ name, size, labelled, className })}>
      {showImage ? (
        <Image
          src={src}
          alt=""
          width={size}
          height={size}
          unoptimized
          className="size-full object-cover"
          onError={() => {
            setFailed(src);
          }}
        />
      ) : (
        avatarInitials(name, size)
      )}
    </span>
  );
}
