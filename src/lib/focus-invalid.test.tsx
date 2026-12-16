// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RadioGroup } from "@/components/ui/Radio";
import { TextField } from "@/components/ui/TextField";
import { watchForms } from "./focus-invalid";

/** A form like the app's: `check` on submit, `answer` from the server a moment later. */
function Form({ server = false }: { server?: boolean }): React.JSX.Element {
  const [errors, setErrors] = useState<{ a?: string; b?: string }>({});
  const [busy, setBusy] = useState(false);
  const fail = (): void => {
    setErrors({ b: "Needed." });
    setBusy(false);
  };
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!server) {
          fail();
          return;
        }
        setErrors({});
        setBusy(true);
        setTimeout(fail, 1_000);
      }}
    >
      <TextField label="First" error={errors.a} />
      <fieldset disabled={busy}>
        <TextField label="Second" error={errors.b} />
      </fieldset>
      <button type="submit">Save</button>
    </form>
  );
}

const submit = (): void => {
  const save = screen.getByRole("button", { name: "Save" });
  save.focus();
  fireEvent.click(save);
};
const wait = (ms: number): void => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};
/** Mutation observers report in a microtask. */
const observed = (): Promise<void> => act(async () => Promise.resolve());

let stop: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  stop = watchForms();
});
afterEach(() => {
  stop();
  cleanup();
  vi.useRealTimers();
});

it("[P5-09] a refused submit moves focus to the first field with an error", async () => {
  render(<Form />);
  submit();
  wait(0);
  await observed();
  expect(document.activeElement).toBe(screen.getByLabelText("Second"));
});

it("[P5-09] the same error again on the next try moves focus again", async () => {
  render(<Form />);
  submit();
  await observed();
  submit();
  wait(0);
  expect(document.activeElement).toBe(screen.getByLabelText("Second"));
});

it("[P5-09] an error the server answers with, in a field disabled meanwhile, takes focus when it arrives", async () => {
  render(<Form server />);
  submit();
  wait(500);
  await observed();
  expect(document.activeElement).not.toBe(screen.getByLabelText("Second"));
  wait(600);
  await observed();
  expect(document.activeElement).toBe(screen.getByLabelText("Second"));
});

it("[P5-09] someone who moved on while the server worked keeps their place", async () => {
  render(<Form server />);
  submit();
  wait(500);
  screen.getByLabelText("First").focus();
  wait(600);
  await observed();
  expect(document.activeElement).toBe(screen.getByLabelText("First"));
});

it("[P5-09] an error shown with no submit (checked while typing) never moves focus", async () => {
  const { rerender } = render(<TextField label="Code" />);
  render(<button type="button">Elsewhere</button>);
  const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
  elsewhere.focus();
  rerender(<TextField label="Code" error="Six digits." />);
  wait(100);
  await observed();
  expect(document.activeElement).toBe(elsewhere);
});

it("[P5-09] a choice group with the error gives focus to its first option", async () => {
  function Choice(): React.JSX.Element {
    const [error, setError] = useState<string>();
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setError("Choose a reason.");
        }}
      >
        <RadioGroup
          label="Reason"
          name="reason"
          options={[
            { value: "a", label: "Not a customer" },
            { value: "b", label: "Wrong shop" },
          ]}
          error={error}
        />
        <button type="submit">Save</button>
      </form>
    );
  }
  render(<Choice />);
  submit();
  wait(0);
  await observed();
  expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Not a customer" }));
});
