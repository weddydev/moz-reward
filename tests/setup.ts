import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Inside a git hook (pre-push runs these tests) git exports GIT_DIR and friends. A test that builds a throwaway repo
// would then commit to the real one (KI-288), so no test ever sees them.
for (const name of Object.keys(process.env)) {
  if (name.startsWith("GIT_")) Reflect.deleteProperty(process.env, name);
}

// Vitest globals are off, so Testing Library cannot register its auto-cleanup; do it explicitly.
afterEach(() => {
  cleanup();
});
