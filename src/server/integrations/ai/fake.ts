import "server-only";
import { processState } from "../fake-support";
import { AiUnavailableError, type ReviewAssistant } from "./types";

export type AiScript =
  { mode: "ok"; text: string } | { mode: "error" } | { mode: "timeout" } | { mode: "empty" };

const FAKE_AI_DOWN = "AI provider down";

const state = processState<{ script: AiScript | null }>("ai", () => ({ script: null }));

/** The fake (TESTING §9) answers with the customer's own words unless a test or `/api/test/fakes` scripts it. */
export const fakeAi = {
  script: (script: AiScript): void => {
    state.script = script;
  },
  reset: (): void => {
    state.script = null;
  },
};

export const fakeAssistant: ReviewAssistant = {
  async draft({ chips, note }) {
    // E2E specs share one server, so a script would reach each other's drafts: this note fails its own call only.
    if (note.includes(FAKE_AI_DOWN)) throw new AiUnavailableError("http-503");
    const script = state.script;
    switch (script?.mode) {
      case "error":
        throw new AiUnavailableError("http-503");
      case "timeout":
        throw new AiUnavailableError("timeout");
      case "empty":
        return { text: "", costMicros: 0 };
      case "ok":
        return { text: script.text, costMicros: 0 };
      case undefined:
        return { text: [...chips, note].filter(Boolean).join(". "), costMicros: 0 };
    }
  },
};
