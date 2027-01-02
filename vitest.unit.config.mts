import base from "./vitest.config.mjs";

/** The unit project alone: what Stryker runs (`stryker.config.mjs`), so mutation needs no database or services. */
const projects = (base.test?.projects ?? []) as { test: { name: string } }[];

const unitOnly = {
  ...base,
  test: { ...base.test, projects: projects.filter((p) => p.test.name === "unit") },
};
export default unitOnly;
