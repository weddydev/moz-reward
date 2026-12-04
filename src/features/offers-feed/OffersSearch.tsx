"use client";

import { Search } from "lucide-react";
import Form from "next/form";
import { IconButton } from "@/components/ui/IconButton";
import { TextField } from "@/components/ui/TextField";
import { type FeedCategory, SEARCH_MAX } from "@/lib/offers/feed";

/** Search by shop or offer; a plain GET form, so it works before the page hydrates. */
export function OffersSearch({
  search,
  category,
}: {
  search: string | null;
  category: FeedCategory | null;
}): React.JSX.Element {
  return (
    <Form action="/offers" role="search" className="flex items-start gap-2">
      <TextField
        name="q"
        type="search"
        label="Search shops or offers"
        defaultValue={search ?? ""}
        maxLength={SEARCH_MAX}
        enterKeyHint="search"
        className="min-w-0 flex-1"
      />
      {category ? <input type="hidden" name="c" value={category} /> : null}
      <IconButton type="submit" icon={Search} variant="round" label="Search" />
    </Form>
  );
}
