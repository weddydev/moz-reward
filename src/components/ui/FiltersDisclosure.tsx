"use client";

import { SlidersHorizontal } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { useHydrated } from "@/lib/use-hydrated";
import { Button } from "./Button";
import { Icon } from "./Icon";

/**
 * A long filter form on a phone (P2-C close design review D10): below md the extra fields fold behind one
 * "Filters (n)" button (n = how many are set), so the search and the results come first. From md the button is
 * gone and the fields sit in the form's grid as before (`display: contents`). Disabled until hydrated (C-20).
 * `submit` is for a form whose every field folds (the fraud list): its apply button folds with them below md, so a
 * full-width primary button doesn't stand alone over nothing (P4-C close design review L1), and from md it keeps
 * the grid cell right after the fields. A form with a field outside the fold (a search box, dates) keeps its
 * button outside, since Enter in a field with no rendered submit button doesn't submit in every browser.
 */
export function FiltersDisclosure({
  active,
  children,
  submit,
}: {
  /** How many of the folded fields hold a value. */
  active: number;
  children: ReactNode;
  /** The form's submit, when it only applies the folded fields: it folds with them below md. */
  submit?: ReactNode;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const hydrated = useHydrated();
  const id = useId();
  return (
    <>
      {/* The wrapper hides it from md: `.m-btn` sets its own display outside Tailwind's layers, so a
          `md:hidden` on the button itself loses. It also steps back by the ghost's 20 px padding (as StaffBoard's
          ghost row), so the icon lines up with the fields below (P2-16 design review D1). */}
      <div className="-ml-5 justify-self-start md:hidden">
        <Button
          type="button"
          variant="ghost"
          size={46}
          celebrate={false}
          icon={<Icon icon={SlidersHorizontal} size={16} />}
          aria-expanded={open}
          aria-controls={id}
          disabled={!hydrated}
          onClick={() => {
            setOpen((o) => !o);
          }}
        >
          {active > 0 ? `Filters (${String(active)})` : "Filters"}
        </Button>
      </div>
      <div id={id} className={open ? "contents" : "max-md:hidden md:contents"}>
        {children}
        {submit}
      </div>
    </>
  );
}
