"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Select } from "@/components/ui/Select";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { useHydrated } from "@/lib/use-hydrated";
import {
  cancelReplacementAction,
  completeReplacementAction,
  sendReplacementAction,
} from "./actions";
import type { TaskView } from "./view";

/**
 * Shops' NFC replacement requests (P2-14, C-129), oldest first. Each moves through: pick a spare tag of that shop
 * and "Mark sent" (the old tag shows "New tag on its way" on the shop's kit), then "Mark replaced" once it is at
 * the counter (the old tag retires, its URL still lands on the shop). "Cancel request" puts the old tag back.
 */
export function ReplacementRequests({ tasks }: { tasks: TaskView[] }): React.JSX.Element {
  return (
    <SettingsCard
      title="Replacement requests"
      description="Shops asking for a new NFC tag, oldest first."
      testId="replacement-requests"
    >
      {tasks.length === 0 ? (
        <EmptyState title="No open requests" message="A shop owner asks from their QR & NFC kit." />
      ) : (
        <ul aria-label="Open replacement requests" className="flex flex-col gap-4">
          {tasks.map((t) => (
            <TaskRow key={t.id} task={t} />
          ))}
        </ul>
      )}
    </SettingsCard>
  );
}

function TaskRow({ task }: { task: TaskView }): React.JSX.Element {
  const router = useRouter();
  const hydrated = useHydrated();
  const [spare, setSpare] = useState(task.spares[0]?.id ?? "");
  const [busy, setBusy] = useState<"send" | "done" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The row keeps its state across refreshes: a spare that arrives after the first render (a batch made while the
  // request is open) or one that is gone must not leave the choice empty. Fall back to the first spare.
  const chosen = task.spares.some((s) => s.id === spare) ? spare : (task.spares[0]?.id ?? "");

  async function run(
    which: "send" | "done" | "cancel",
    call: () => Promise<{ ok: boolean; error?: { message: string } }>,
    done: string,
  ): Promise<void> {
    setBusy(which);
    setError(null);
    try {
      const res = await call();
      if (!res.ok) {
        setError(res.error?.message ?? "That didn't work. Please try again.");
        return;
      }
      toast(done, "success");
      router.refresh();
    } catch {
      setError(networkErrorMessage());
    } finally {
      setBusy(null);
    }
  }

  const sent = task.status === "replacement_sent";
  return (
    <li
      className="border-line flex flex-col gap-3 border-b pb-4 last:border-b-0 last:pb-0"
      data-testid="replacement-row"
      data-task-id={task.id}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold [overflow-wrap:anywhere]">
          {task.shop} <span className="text-ink-2 font-mono">· {task.code}</span>
        </span>
        <Badge tone={sent ? "business" : "warning"}>
          {sent ? "New tag sent" : "Replacement requested"}
        </Badge>
      </div>
      <p className="text-small text-ink-2 [overflow-wrap:anywhere]">
        Tag <span className="font-mono">{task.tag}</span> · asked by {task.requestedBy},{" "}
        {task.requestedAt}
        {task.sentTag ? (
          <>
            {" "}
            · new tag <span className="font-mono">{task.sentTag}</span>
          </>
        ) : null}
      </p>
      <fieldset
        disabled={!hydrated || busy !== null}
        data-hydrating={hydrated ? undefined : ""}
        className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
      >
        {sent ? (
          <Button
            size={46}
            loading={busy === "done"}
            data-testid="replacement-done"
            onClick={() =>
              void run(
                "done",
                () => completeReplacementAction({ taskId: task.id }),
                "Tag replaced. The old tag's link still opens the shop.",
              )
            }
          >
            Mark replaced
          </Button>
        ) : task.spares.length > 0 ? (
          <>
            <Select
              label="Spare tag to send"
              className="sm:w-96 sm:max-w-full"
              value={chosen}
              onChange={(e) => {
                setSpare(e.target.value);
              }}
              options={task.spares.map((s) => ({ value: s.id, label: s.label }))}
              data-testid="replacement-spare"
            />
            <Button
              size={46}
              loading={busy === "send"}
              data-testid="replacement-send"
              onClick={() =>
                void run(
                  "send",
                  () => sendReplacementAction({ taskId: task.id, tagId: chosen }),
                  "Marked sent. The shop sees a new tag on its way.",
                )
              }
            >
              Mark sent
            </Button>
          </>
        ) : (
          <p className="text-small text-ink-2" data-testid="replacement-no-spare">
            No spare tag for {task.code} yet: make a batch for it below.
          </p>
        )}
        <Button
          size={46}
          variant="ghost"
          loading={busy === "cancel"}
          data-testid="replacement-cancel"
          onClick={() =>
            void run(
              "cancel",
              () => cancelReplacementAction({ taskId: task.id }),
              "Request cancelled. The old tag is active again.",
            )
          }
        >
          Cancel request
        </Button>
      </fieldset>
      {error ? (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      ) : null}
    </li>
  );
}
