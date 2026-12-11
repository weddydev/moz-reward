"use client";

import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { IconButton } from "@/components/ui/IconButton";
import { TextField } from "@/components/ui/TextField";
import { MARKET_SEARCH_MAX, normaliseMarketSearch } from "@/lib/marketplace/feed";
import { formValue } from "@/lib/use-hydrated";
import { marketHref } from "./view";

/** Search the Market's titles and descriptions; a plain GET form, so it works before the page hydrates. */
export function MarketSearch({
  search,
  category,
}: {
  search: string | null;
  category: string | null;
}): React.JSX.Element {
  const router = useRouter();
  return (
    <form
      action="/market"
      role="search"
      className="flex min-w-0 flex-1 items-start gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        router.push(
          marketHref({ search: normaliseMarketSearch(formValue(e.currentTarget, "q")), category }),
        );
      }}
    >
      <TextField
        name="q"
        type="search"
        label="Search for items"
        defaultValue={search ?? ""}
        maxLength={MARKET_SEARCH_MAX}
        enterKeyHint="search"
        className="min-w-0 flex-1"
      />
      {category ? <input type="hidden" name="c" value={category} /> : null}
      <IconButton type="submit" icon={Search} variant="round" label="Search" />
    </form>
  );
}
