"use client";

import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { IconButton } from "@/components/ui/IconButton";
import { TextField } from "@/components/ui/TextField";
import { type FeedCategory, normaliseSearch, SEARCH_MAX, SEARCH_MIN } from "@/lib/offers/feed";
import { formValue } from "@/lib/use-hydrated";
import { offersHref } from "./href";

/** Search by shop or offer; a plain GET form, so it works before the page hydrates. */
export function OffersSearch({
  search,
  category,
}: {
  search: string | null;
  category: FeedCategory | null;
}): React.JSX.Element {
  const router = useRouter();
  return (
    <form
      action="/offers"
      role="search"
      className="flex items-start gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        router.push(
          offersHref({ search: normaliseSearch(formValue(e.currentTarget, "q")), category }),
        );
      }}
    >
      <TextField
        name="q"
        type="search"
        label="Search shops or offers"
        defaultValue={search ?? ""}
        minLength={SEARCH_MIN}
        maxLength={SEARCH_MAX}
        enterKeyHint="search"
        className="min-w-0 flex-1"
      />
      {category ? <input type="hidden" name="c" value={category} /> : null}
      <IconButton type="submit" icon={Search} variant="round" label="Search" />
    </form>
  );
}
