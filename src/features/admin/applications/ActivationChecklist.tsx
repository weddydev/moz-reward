import { Check, Circle } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import type { ChecklistItem } from "../billing-view";

/**
 * Screen 20's checklist (P2-09): what the activation still needs, ticked as the form fills in. An admin who can't
 * activate sees only the first line and who does it.
 */
export function ActivationChecklist({
  id,
  items,
  canActivate,
}: {
  id: string;
  items: ChecklistItem[];
  canActivate: boolean;
}): React.JSX.Element {
  return (
    <section
      aria-labelledby={id}
      className="min-w-0 lg:col-start-2 lg:row-start-1 lg:self-start"
      data-testid="activation-checklist"
    >
      <Card className="flex flex-col gap-3 p-5">
        <h2 id={id} className="text-h3">
          Checklist
        </h2>
        <ul className="flex flex-col gap-2">
          {(canActivate ? items : items.slice(0, 1)).map((item) => (
            <li
              key={item.key}
              className="text-body flex items-center gap-2"
              data-done={item.done ? "" : undefined}
            >
              <Icon
                icon={item.done ? Check : Circle}
                className={item.done ? "text-success shrink-0" : "text-ink-2 shrink-0"}
              />
              <span className={item.done ? undefined : "text-ink-2"}>
                {item.label}
                <span className="sr-only">{item.done ? ", done" : ", to do"}</span>
              </span>
            </li>
          ))}
        </ul>
        {!canActivate ? (
          <p className="text-small text-ink-2">
            An admin owner or finance activates the shop once the payment is in.
          </p>
        ) : null}
      </Card>
    </section>
  );
}
