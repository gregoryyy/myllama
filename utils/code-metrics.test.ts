// Keeps the codebase from sliding back after the v0.4.5 cleanup (docs/code-metrics.md): no function
// above complexity 50, and no import cycles besides the known ones (to be removed by the package split).
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs script without types
import { analyze } from "./code-metrics.mjs";

/** The ceiling: above this a function is hard to test and change safely. */
const MAX_COMPLEXITY = 50;

/** Cycles that exist today, each as its sorted files joined with " ↔ ". Remove a line when it's fixed. */
const KNOWN_CYCLES = [
  "apps/server/src/config.ts ↔ apps/server/src/guardrails.ts ↔ apps/server/src/projects.ts ↔ apps/server/src/rules.ts ↔ apps/server/src/yamlFile.ts",
  "apps/server/src/retrieval.ts ↔ apps/server/src/scratch.ts ↔ apps/server/src/tools.ts",
  "packages/core/src/index.ts ↔ packages/core/src/tokens.ts",
  "packages/search/src/index.ts ↔ packages/search/src/searxng.ts",
];

type Fn = { file: string; name: string; line: number; complexity: number };

describe("code metrics", () => {
  const m = analyze() as { functions: Fn[]; cycles: string[][] };

  it(`has no function above complexity ${MAX_COMPLEXITY}`, () => {
    const over = m.functions.filter((f) => f.complexity > MAX_COMPLEXITY).map((f) => `${f.file}:${f.line} ${f.name} (${f.complexity})`);
    expect(over, "split these into smaller functions (pnpm metrics shows the hotspots)").toEqual([]);
  });

  it("has no new import cycles", () => {
    const now = m.cycles.map((c) => c.join(" ↔ "));
    expect(now.filter((c) => !KNOWN_CYCLES.includes(c)), "a new import cycle: move the shared part into its own module").toEqual([]);
  });

  it("lists only cycles that still exist", () => {
    const now = new Set(m.cycles.map((c) => c.join(" ↔ ")));
    expect(KNOWN_CYCLES.filter((c) => !now.has(c)), "this cycle is gone: remove it from KNOWN_CYCLES").toEqual([]);
  });
});
